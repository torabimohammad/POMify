package pages;

import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;

public class ContentPage {

  private final WebDriver driver;
  private final By newContentLinkLocator = By.linkText("New content");
  private final By titleInputLocator = By.id("jstitle");
  private final By switchButtonLocator = By.id("jsbuttonSwitch");
  private final By saveButtonLocator = By.id("jsbuttonSave");
  private final By draftTabLocator = By.id("draft-tab");

  private final By firstContentTitleLocator = By.xpath(
    "//*[@id='pages']/table/tbody/tr[1]/td[1]/div[1]/a"
  );

  private final By contentLinkLocator = By.linkText("Content");
  private final By firstContentRowLocator = By.xpath(
    "//*[@id='pages']/table/tbody/tr[1]"
  );
  private final By optionsSidebarLocator = By.id("jsoptionsSidebar");
  private final By categoryDropdownLocator = By.id("jscategory");

  private final By advancedTabLocator = By.id("nav-advanced-tab");
  private final By parentSelectLocator = By.xpath(
    "//*[@id='nav-advanced']/div[5]/span/span[1]/span"
  );
  private final By parentInputLocator = By.xpath(
    "/html/body/span/span/span[1]/input"
  );
  private final By parentResultLocator = By.xpath(
    "//*[@id='select2-jsparent-results']/li"
  );
  private final By parentContainerLocator = By.id("select2-jsparent-container");

  private final By positionInputLocator = By.id("jsposition");
  private final By positionSaveButtonLocator = By.id("jsbuttonSave");

  private final By dateInputLocator = By.id("jsdate");

  private final By seoTabLocator = By.id("nav-seo-tab");
  private final By slugInputLocator = By.id("jsslug");

  private final By pagesTableLocator = By.id("pages");
  private final By deleteButtonLocator = By.xpath(
    "//*[@id='pages']/table/tbody/tr[3]/td[3]/a[3]"
  );
  private final By confirmDeleteButtonLocator = By.xpath(
    "//*[@id='jsdeletePageModal']/div/div/div[2]/button[2]"
  );

  public ContentPage(WebDriver driver) {
    this.driver = driver;
  }

  public void createDraft(String title) {
    driver.findElement(newContentLinkLocator).click();
    driver.findElement(titleInputLocator).sendKeys(title);
    driver.findElement(switchButtonLocator).click();
    driver.findElement(saveButtonLocator).click();
  }

  public boolean isContentNotInPagesTable(String title) {
    By contentLocator = By.xpath(
      "//*[@id='pages']/table/tbody/tr[1]/td[1]/div[1]/a"
    );
    WebElement contentElement = driver.findElement(contentLocator);
    return !contentElement.getText().contains(title);
  }

  public void clickDraftTab() {
    driver.findElement(draftTabLocator).click();
  }

  public String getContentFromDraftTable() {
    By contentLocator = By.xpath(
      "//*[@id='draft']/table/tbody/tr/td[1]/div[1]/a"
    );
    WebElement contentElement = driver.findElement(contentLocator);
    return contentElement.getText();
  }

  public String getFirstContentTitle() {
    WebElement firstContentTitleElement = driver.findElement(
      firstContentTitleLocator
    );
    return firstContentTitleElement.getText();
  }

  public void clickContentLink() {
    driver.findElement(contentLinkLocator).click();
  }

  public void clickFirstContentRowOptions() {
    WebElement firstContentRow = driver.findElement(firstContentRowLocator);
    firstContentRow.findElement(By.xpath("td[3]/a[2]")).click();
  }

  public void clickOptionsSidebar() {
    driver.findElement(optionsSidebarLocator).click();
  }

  public void selectCategory(String category) {
    WebDriverWait wait = new WebDriverWait(driver, 10);
    WebElement categoryDropdown = wait.until(
      ExpectedConditions.elementToBeClickable(categoryDropdownLocator)
    );
    new org.openqa.selenium.support.ui.Select(
      categoryDropdown
    ).selectByVisibleText(category);
  }

  public String getSelectedCategory() {
    WebElement categoryDropdown = driver.findElement(categoryDropdownLocator);
    return new org.openqa.selenium.support.ui.Select(categoryDropdown)
      .getFirstSelectedOption()
      .getText();
  }

  public void clickSaveButton() {
    driver.findElement(saveButtonLocator).click();
  }

  public void clickAdvancedTab() {
    driver.findElement(advancedTabLocator).click();
  }

  public void clickParentSelect() {
    driver.findElement(parentSelectLocator).click();
  }

  public void setParent(String parent) {
    driver.findElement(parentInputLocator).sendKeys(parent);
    driver.findElement(parentResultLocator).click();
  }

  public String getParentContainerTitle() {
    WebDriverWait wait = new WebDriverWait(driver, 10);
    WebElement parentContainer = wait.until(
      ExpectedConditions.visibilityOfElementLocated(parentContainerLocator)
    );
    return parentContainer.getAttribute("title");
  }

  public void clearPosition() {
    driver.findElement(positionInputLocator).clear();
  }

  public void setPosition(String position) {
    driver.findElement(positionInputLocator).sendKeys(position);
  }

  public void clickPositionSaveButton() {
    driver.findElement(positionSaveButtonLocator).click();
  }

  public String getPositionValue() {
    return driver.findElement(positionInputLocator).getAttribute("value");
  }

  public void clearDateInput() {
    driver.findElement(dateInputLocator).clear();
  }

  public void setDateInput(String date) {
    driver.findElement(dateInputLocator).sendKeys(date);
  }

  public String getDateInputValue() {
    return driver.findElement(dateInputLocator).getAttribute("value");
  }

  public void clickSeoTab() {
    driver.findElement(seoTabLocator).click();
  }

  public void clearSlugInput() {
    driver.findElement(slugInputLocator).clear();
  }

  public void setSlugInput(String slug) {
    driver.findElement(slugInputLocator).sendKeys(slug);
  }

  public String getFirstContentUrl() {
    WebDriverWait wait = new WebDriverWait(driver, 10);
    WebElement firstContentRow = wait.until(
      ExpectedConditions.visibilityOfElementLocated(firstContentRowLocator)
    );
    return firstContentRow.findElement(By.tagName("a")).getAttribute("href");
  }

  public void navigateToContent() {
    driver.findElement(By.linkText("Content")).click();
  }

  public void deletePost() {
    driver.findElement(deleteButtonLocator).click();
    driver.findElement(confirmDeleteButtonLocator).click();
  }

  public boolean isPostDeleted(String postTitle) {
    WebDriverWait wait = new WebDriverWait(driver, 10);
    WebElement pagesTable = wait.until(
      ExpectedConditions.presenceOfElementLocated(pagesTableLocator)
    );
    return !pagesTable.getText().contains(postTitle);
  }
}
