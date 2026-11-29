package pages;

import org.openqa.selenium.By;

public class UsersPage {

  private final By usersLink = By.linkText("Users");
  private final By addUserButton = By.xpath("/html/body/div[3]/div/div[2]/a");
  private final By newUserUsernameField = By.id("jsnew_username");
  private final By newUserPasswordField = By.id("jsnew_password");
  private final By newUserConfirmPasswordField = By.id("jsconfirm_password");
  private final By newUserEmailField = By.id("jsemail");
  private final By newUserRoleDropdown = By.id("jsrole");
  private final By newUserSaveButton = By.xpath(
    "//*[@id=\"jsform\"]/div[1]/div/button"
  );

  public void navigateToUsersPage() {
    driver.findElement(usersLink).click();
  }

  public void addUser(
    String username,
    String password,
    String confirmPassword,
    String email,
    String role
  ) {
    driver.findElement(addUserButton).click();
    driver.findElement(newUserUsernameField).sendKeys(username);
    driver.findElement(newUserPasswordField).sendKeys(password);
    driver.findElement(newUserConfirmPasswordField).sendKeys(confirmPassword);
    driver.findElement(newUserEmailField).sendKeys(email);
    new Select(driver.findElement(newUserRoleDropdown)).selectByVisibleText(
      role
    );
    driver.findElement(newUserSaveButton).click();
  }

  public boolean isUserAdded(String username) {
    return driver
      .findElements(
        By.xpath("/html/body/div[3]/div/div[2]/table/tbody/tr/td[1]/a")
      )
      .stream()
      .anyMatch(element -> element.getText().equals(username));
  }
}
