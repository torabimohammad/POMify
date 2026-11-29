package pages;

import org.openqa.selenium.By;

public class LoginPage {

  private final By usernameField = By.id("jsusername");
  private final By passwordField = By.id("jspassword");
  private final By saveButton = By.name("save");

  public void login(String username, String password) {
    driver.findElement(usernameField).sendKeys(username);
    driver.findElement(passwordField).sendKeys(password);
    driver.findElement(saveButton).click();
  }
}
